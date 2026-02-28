package com.example.pages;

import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;

public class SamplePage {

    private WebDriver driver;
    private By loginButton = By.id("login");
    private By searchInput = By.name("q");

    public SamplePage(WebDriver driver) {
        this.driver = driver;
    }

    public void clickLogin() {
        driver.findElement(loginButton).click();
    }

    public void search(String term) {
        driver.findElement(searchInput).sendKeys(term);
    }
}
